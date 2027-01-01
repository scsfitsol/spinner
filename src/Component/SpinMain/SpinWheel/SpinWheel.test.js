import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import axios from "axios";
import SpinWheel from "./index";
import CongratulationsCard from "./Congratulation";

jest.mock("axios", () => ({
  __esModule: true,
  default: { post: jest.fn() },
}));

const EMAIL = "participant@example.com";

beforeAll(() => {
  HTMLCanvasElement.prototype.getContext = () =>
    new Proxy(
      { measureText: () => ({ width: 0 }) },
      { get: (target, prop) => (prop in target ? target[prop] : () => {}) }
    );
});

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem("email", EMAIL);
  window.alert = jest.fn();
  axios.post.mockReset();
});

const renderWithRouter = (ui) => render(<MemoryRouter>{ui}</MemoryRouter>);

test("spinning asks the server to draw and shows the prize it returns", async () => {
  axios.post.mockResolvedValue({ data: { prize: "25% Carbon neutral" } });
  const random = jest.spyOn(Math, "random").mockReturnValue(0.95);

  try {
    renderWithRouter(<SpinWheel />);
    fireEvent.click(screen.getByRole("button", { name: /Spin the Wheel/i }));

    await screen.findByRole(
      "button",
      { name: /Calculate your emissions/i },
      { timeout: 15000 }
    );
    expect(document.body).toHaveTextContent("offset 25% your");
    expect(axios.post).toHaveBeenCalledTimes(1);
    expect(axios.post).toHaveBeenCalledWith(expect.stringMatching(/\/spin$/), {
      businessEmail: EMAIL,
    });
  } finally {
    random.mockRestore();
  }
}, 20000);

test("the wheel does not spin for a prize the contest does not define", async () => {
  axios.post.mockResolvedValue({ data: { prize: "250% Carbon neutral" } });

  renderWithRouter(<SpinWheel />);
  fireEvent.click(screen.getByRole("button", { name: /Spin the Wheel/i }));

  await waitFor(() => expect(window.alert).toHaveBeenCalled());
  expect(
    screen.queryByRole("button", { name: /Calculate your emissions/i })
  ).not.toBeInTheDocument();
});

test("claiming a carbon neutral prize does not submit a prize percent", () => {
  renderWithRouter(<CongratulationsCard prize="100% Carbon neutral" />);

  fireEvent.click(
    screen.getByRole("button", { name: /Calculate your emissions/i })
  );

  expect(axios.post).not.toHaveBeenCalled();
  expect(localStorage.getItem("spinValue")).toBeNull();
});
